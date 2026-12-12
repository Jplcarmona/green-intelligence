"""Estimate the probability of 90 days without a confirmed sale after a cutoff."""

import json
import sys
from bisect import bisect_left
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from statistics import fmean

from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from purchase_forecast import comparison_metrics
from customer_features import churn_features as feature_vector
from customer_model import logistic_artifact


HORIZON = timedelta(days=90)
SNAPSHOT_STEP = timedelta(days=30)
MAX_HISTORY = timedelta(days=730)
EVALUATION_CUTS = 3
MIN_TRAIN_CUTS = 3
MIN_TRAIN_CASES = 100
MIN_CUSTOMERS_PER_CLASS = 10
TOP_CUSTOMERS = 20
REFERENCE_PRIOR = 30


@dataclass(frozen=True)
class Observation:
    customer: str
    features: tuple
    churn: bool


def build_snapshots(known_days, cutoff):
    first = min((days[0] for days in known_days.values()), default=cutoff)
    age = cutoff - first
    if age < 2 * HORIZON:
        return {}

    earliest = cutoff - min(MAX_HISTORY, age - HORIZON)
    latest_mature = cutoff - HORIZON
    snapshots = {}
    for offset in range((latest_mature - earliest) // SNAPSHOT_STEP, -1, -1):
        cut = latest_mature - offset * SNAPSHOT_STEP
        end = cut + HORIZON
        events = []
        for customer, days in known_days.items():
            values = feature_vector(days, cut)
            if values is not None:
                features, _, index = values
                churn = index == len(days) or days[index] > end
                events.append(Observation(customer, features, churn))
        if events:
            snapshots[cut] = events
    return snapshots


def reference_band(features):
    recency, _, days_90, *_ = features
    return bisect_left((30, 60), recency), min(days_90, 3)


def fit(snapshots, cutoff):
    mature = [events for cut, events in snapshots.items() if cut + HORIZON <= cutoff]
    history = [case for events in mature for case in events]
    if len(mature) < MIN_TRAIN_CUTS or len(history) < MIN_TRAIN_CASES:
        return None

    customers = {False: set(), True: set()}
    reference_cases = defaultdict(list)
    for case in history:
        customers[case.churn].add(case.customer)
        reference_cases[reference_band(case.features)].append(case.churn)
    if min(map(len, customers.values())) < MIN_CUSTOMERS_PER_CLASS:
        return None

    targets = [case.churn for case in history]
    prevalence = fmean(targets)
    reference = {band: (sum(labels) + REFERENCE_PRIOR * prevalence) / (len(labels) + REFERENCE_PRIOR)
                 for band, labels in reference_cases.items()}
    model = make_pipeline(StandardScaler(), LogisticRegression(C=0.5, max_iter=1000))
    model.fit([case.features for case in history], targets)
    return model, prevalence, reference


def evaluate(snapshots, cutoff):
    outcomes, evaluated = [], []
    scores = {'model': [], 'reference': []}
    top_hits = dict.fromkeys(scores, 0)
    top_total = 0
    for cut, events in snapshots.items():
        distance = cutoff - cut
        if distance > EVALUATION_CUTS * HORIZON or distance % HORIZON:
            continue
        fitted = fit(snapshots, cut)
        if fitted is None:
            continue

        model, prevalence, reference = fitted
        features = [case.features for case in events]
        probabilities = {
            'model': model.predict_proba(features)[:, 1],
            'reference': [reference.get(reference_band(row), prevalence) for row in features],
        }
        outcomes.extend(case.churn for case in events)
        top_total += min(TOP_CUSTOMERS, len(events))
        for method, estimates in probabilities.items():
            scores[method].extend(estimates)
            ranking = sorted(zip(events, estimates), key=lambda pair: (-pair[1], pair[0].customer))
            top_hits[method] += sum(case.churn for case, _ in ranking[:TOP_CUSTOMERS])
        evaluated.append(cut.isoformat())

    comparison = {
        method: comparison_metrics(outcomes, estimates,
                                   top_hits[method] if outcomes else None,
                                   top_total if outcomes else None)
        for method, estimates in scores.items()
    }
    return {
        'testCuts': evaluated,
        'testObservations': len(outcomes),
        'churnCases': sum(outcomes),
        'comparison': comparison,
    }


def forecast(payload):
    cutoff = date.fromisoformat(payload['asOf'])
    sales = defaultdict(set)
    for entry in payload['sales']:
        day = date.fromisoformat(entry['date'])
        if day <= cutoff:
            sales[entry['clientId']].add(day)
    known_days = {customer: sorted(sales[customer]) for customer in sorted(sales)}
    snapshots = build_snapshots(known_days, cutoff)
    evaluation = evaluate(snapshots, cutoff)

    clients = sorted(set(payload['clients']))
    eligible = []
    for customer in clients:
        values = feature_vector(known_days.get(customer, ()), cutoff)
        if values is not None:
            eligible.append((customer, values))

    fitted = fit(snapshots, cutoff) if eligible or payload.get('trainOnly') else None
    rows = []
    if fitted and not payload.get('trainOnly'):
        model, _, _ = fitted
        scores = model.predict_proba([values[0] for _, values in eligible])[:, 1]
        for (customer, (_, last, purchase_days)), score in zip(eligible, scores):
            rows.append({'cliente_id': customer, 'probabilidad': round(float(score), 6),
                         'ultima_compra': last.isoformat(), 'dias_con_compra': purchase_days})
        rows.sort(key=lambda row: (-row['probabilidad'], row['cliente_id']))

    result = {
        'rows': rows,
        'evaluation': {
            **evaluation,
            'through': (cutoff + HORIZON).isoformat(),
            'unscored': len(clients) - len(rows),
            'eligible': len(eligible),
            'method': 'regularized-logistic-regression',
            'referenceMethod': 'recency-frequency',
        },
    }
    if payload.get('trainOnly'):
        result['artifact'] = logistic_artifact(fitted[0]) if fitted else None
    return result


if __name__ == '__main__':
    sys.stdout.buffer.write(json.dumps(forecast(json.load(sys.stdin.buffer)), allow_nan=False).encode('utf-8'))
