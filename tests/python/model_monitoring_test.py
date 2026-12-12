import unittest
from datetime import date, timedelta

from model_monitoring import monitor, observed_performance


CUTOFF = date(2026, 10, 31)


def sample(size, offsets):
    clients = [str(i) for i in range(size)]
    return {'asOf': CUTOFF.isoformat(), 'clients': clients,
            'sales': [{'clientId': client, 'date': (CUTOFF - timedelta(days=offset)).isoformat()}
                      for client in clients for offset in offsets]}


def result(current, reference, observations=()):
    payload = {'source': 'synthetic', 'current': current, 'models': [
        {'name': name, 'trained': {'asOf': CUTOFF.isoformat()}, 'reference': reference,
         'baselineBrier': 0.2, 'observations': observations}
        for name in ('purchase-forecast', 'churn-forecast')]}
    return monitor(payload)['models']


class MonitoringTests(unittest.TestCase):
    def test_same_data_are_stable_with_outcomes_pending(self):
        cohort = sample(30, [15, 40, 70])
        for model in result(cohort, cohort):
            self.assertEqual(model['recommendation'], 'stable')
            self.assertEqual(model['drift']['maximum'], 0)
            self.assertIsNone(model['performance']['brier'])

    def test_strong_drift_from_distinct_recency_bands(self):
        for model in result(sample(30, [65, 80, 150]), sample(30, [15, 40, 70])):
            self.assertEqual(model['recommendation'], 'review-training')
            self.assertEqual(model['drift']['maximum'], 100)

    def test_limited_sample_abstains_from_drift_assessment(self):
        for model in result(sample(29, [65, 80, 150]), sample(30, [15, 40, 70])):
            self.assertEqual(model['recommendation'], 'insufficient')
            self.assertIsNone(model['drift']['maximum'])

    def test_brier_checks_polarity_and_requires_both_outcomes(self):
        observations = [{'purchased': True, 'probability': 0.8}] * 15
        observations += [{'purchased': False, 'probability': 0.2}] * 15
        self.assertEqual(observed_performance('purchase-forecast', observations, 0.2)['brier'], 0.04)
        self.assertEqual(observed_performance('churn-forecast', observations, 0.2)['brier'], 0.64)
        self.assertFalse(observed_performance('purchase-forecast', observations[:15] * 2, 0.2)['comparable'])
        cohort = sample(30, [15, 40, 70])
        purchase, churn = result(cohort, cohort, observations)
        self.assertEqual(purchase['recommendation'], 'stable')
        self.assertEqual(churn['recommendation'], 'review-training')
