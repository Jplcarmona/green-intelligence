"""Train the pilot probability of reaching a customer's purchase-cycle threshold."""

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

from customer_features import PurchaseCycle, inactivity_features
from customer_model import logistic_artifact
from purchase_forecast import comparison_metrics


SNAPSHOT_STEP = timedelta(days=30)
EVALUATION_WINDOW = timedelta(days=90)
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
    cycle: PurchaseCycle
    inactivity: bool | None


def build_snapshots(known_days, cutoff):
    first = min((days[0] for days in known_days.values()), default=cutoff)
    age = min(cutoff - first, MAX_HISTORY)
    snapshots = {}
    for offset in range(age // SNAPSHOT_STEP, 0, -1):
        cut = cutoff - offset * SNAPSHOT_STEP
        events = []
        for customer, days in known_days.items():
            cycle = inactivity_features(days, cut)
            if cycle is None or not cycle.days_until:
                continue

            outcome = None
            if cycle.target_date <= cutoff:
                index = cycle.observed_days
                outcome = index == len(days) or days[index] > cycle.target_date
            events.append(Observation(customer, cycle, outcome))
        if events:
            snapshots[cut] = events
    return snapshots


def reference_band(cycle):
    elapsed_cycles = cycle.features[2]
    return bisect_left((0.5, 1, 1.5), elapsed_cycles), bisect_left((15, 30, 60), cycle.days_until)


def fit(snapshots, cutoff):
    history = []
    mature_cuts = 0
    for cut, events in snapshots.items():
        if cut >= cutoff:
            continue

        mature = [case for case in events if case.cycle.target_date <= cutoff and case.inactivity is not None]
        if mature:
            history.extend(mature)
            mature_cuts += 1
    if mature_cuts < MIN_TRAIN_CUTS or len(history) < MIN_TRAIN_CASES:
        return None

    customers = {False: set(), True: set()}
    reference_cases = defaultdict(list)
    for case in history:
        customers[case.inactivity].add(case.customer)
        reference_cases[reference_band(case.cycle)].append(case.inactivity)
    if min(map(len, customers.values())) < MIN_CUSTOMERS_PER_CLASS:
        return None

    targets = [case.inactivity for case in history]
    prevalence = fmean(targets)
    reference = {band: (sum(labels) + REFERENCE_PRIOR * prevalence) / (len(labels) + REFERENCE_PRIOR)
                 for band, labels in reference_cases.items()}
    model = make_pipeline(StandardScaler(), LogisticRegression(C=0.5, max_iter=1000))
    model.fit([case.cycle.features for case in history], targets)
    return model, prevalence, reference


def evaluate(snapshots, cutoff):
    outcomes, evaluated = [], []
    scores = {'model': [], 'reference': []}
    top_hits = dict.fromkeys(scores, 0)
    top_total = 0
    excluded = 0
    for cut, events in snapshots.items():
        distance = cutoff - cut
        if distance > EVALUATION_CUTS * EVALUATION_WINDOW or distance % EVALUATION_WINDOW:
            continue

        fitted = fit(snapshots, cut)
        if fitted is None:
            continue

        end = cut + EVALUATION_WINDOW
        window = [case for case in events if case.cycle.target_date <= end and case.inactivity is not None]
        excluded += len(events) - len(window)
        if not window:
            continue

        model, prevalence, reference = fitted
        probabilities = {
            'model': model.predict_proba([case.cycle.features for case in window])[:, 1],
            'reference': [reference.get(reference_band(case.cycle), prevalence) for case in window],
        }
        outcomes.extend(case.inactivity for case in window)
        top_total += min(TOP_CUSTOMERS, len(window))
        for method, estimates in probabilities.items():
            scores[method].extend(estimates)
            ranking = sorted(zip(window, estimates), key=lambda pair: (-pair[1], pair[0].customer))
            top_hits[method] += sum(case.inactivity for case, _ in ranking[:TOP_CUSTOMERS])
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
        'longHorizonExclusions': excluded,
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
    fitted = fit(snapshots, cutoff)
    artifact = {**logistic_artifact(fitted[0]), 'featureSet': 'purchase-cycle-v1'} if fitted else None
    cycles = [inactivity_features(known_days.get(customer, ()), cutoff) for customer in set(payload['clients'])]
    pending = sum(cycle is not None and cycle.days_until > 0 for cycle in cycles)
    reached = sum(cycle is not None and cycle.days_until == 0 for cycle in cycles)
    return {
        'artifact': artifact,
        'evaluation': {
            **evaluate(snapshots, cutoff),
            'eligible': pending + reached,
            'pending': pending,
            'reached': reached,
            'unscored': len(cycles) - reached - (pending if fitted else 0),
            'method': 'regularized-logistic-regression',
            'referenceMethod': 'elapsed-cycles-and-remaining-days',
            'featureSet': 'purchase-cycle-v1',
        },
    }


if __name__ == '__main__':
    sys.stdout.buffer.write(json.dumps(forecast(json.load(sys.stdin.buffer)), allow_nan=False).encode('utf-8'))
