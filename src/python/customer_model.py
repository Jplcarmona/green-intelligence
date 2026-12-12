"""Store numerical model state as JSON and score a selected customer without fitting."""

import json
import struct
import sys
from datetime import date
from math import exp
from statistics import fmean

from customer_features import churn_features, inactivity_features, purchase_features


def forest_artifact(model):
    trees = []
    for estimator in model.estimators_:
        tree = estimator.tree_
        probabilities = [float(counts[1] / sum(counts)) for counts in tree.value[:, 0, :]]
        trees.append({'left': tree.children_left.tolist(), 'right': tree.children_right.tolist(),
                      'feature': tree.feature.tolist(), 'threshold': tree.threshold.tolist(),
                      'probability': probabilities})
    return {'kind': 'forest', 'trees': trees}


def logistic_artifact(model):
    scaler, classifier = (step for _, step in model.steps)
    return {'kind': 'logistic', 'mean': scaler.mean_.tolist(), 'scale': scaler.scale_.tolist(),
            'weight': classifier.coef_[0].tolist(), 'intercept': float(classifier.intercept_[0])}


def tree_probability(tree, features):
    node = 0
    while tree['left'][node] != -1:
        branch = 'left' if features[tree['feature'][node]] <= tree['threshold'][node] else 'right'
        node = tree[branch][node]
    return tree['probability'][node]


def probability(model, features):
    if model['kind'] == 'forest':
        # scikit-learn converts the inputs of its forest to float32.
        values = [struct.unpack('f', struct.pack('f', value))[0] for value in features]
        return fmean(tree_probability(tree, values) for tree in model['trees'])
    if model['kind'] == 'logistic':
        values = zip(features, model['mean'], model['scale'], model['weight'])
        logit = model['intercept'] + sum((value - mean) / scale * weight for value, mean, scale, weight in values)
        return 1 / (1 + exp(-logit)) if logit >= 0 else exp(logit) / (1 + exp(logit))
    raise ValueError('Formato de modelo de cliente desconocido.')


def predict(payload):
    cutoff = date.fromisoformat(payload['asOf'])
    days = sorted({date.fromisoformat(day) for day in payload['purchaseDays']})
    feature_builders = {'purchase-forecast': purchase_features, 'churn-forecast': churn_features}
    results = {}
    for name, model in payload['models'].items():
        if name == 'churn-forecast' and model.get('featureSet') == 'purchase-cycle-v1':
            cycle = inactivity_features(days, cutoff)
            if cycle is None:
                continue

            results[name] = {
                'status': 'predicted' if cycle.days_until else 'inactivity-reached',
                'probability': round(probability(model, cycle.features), 6) if cycle.days_until else None,
                'targetDate': cycle.target_date.isoformat(),
                'cycleDays': cycle.cycle_days,
                'daysUntil': cycle.days_until,
            }
        else:
            features = feature_builders[name](days, cutoff)
            if features is not None:
                results[name] = round(probability(model, features[0]), 6)
    return results


if __name__ == '__main__':
    sys.stdout.buffer.write(json.dumps(predict(json.load(sys.stdin.buffer)), allow_nan=False).encode('utf-8'))
