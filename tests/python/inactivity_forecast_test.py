import unittest
from dataclasses import replace
from datetime import date, timedelta
from unittest.mock import patch

from customer_features import inactivity_features
from customer_model import predict
import inactivity_forecast as model


class InactivityForecastTests(unittest.TestCase):
    def test_cycle_uses_recent_intervals_and_excludes_future_purchases(self):
        start = date(2026, 1, 1)
        dates = [start + timedelta(days=offset) for offset in (0, 120, 122, 126, 132, 140, 150, 162)]
        cutoff = dates[-1] + timedelta(days=5)
        expected = inactivity_features(dates, cutoff)
        self.assertEqual(expected, inactivity_features([*dates, cutoff + timedelta(days=1)], cutoff))
        self.assertEqual(expected.cycle_days, 8)
        self.assertEqual(expected.features[-1], 5)
        self.assertEqual(expected.days_until, 11)

    def test_portable_contract_keeps_legacy_scores_and_observes_an_exact_threshold(self):
        legacy = {'kind': 'logistic', 'mean': [0] * 8, 'scale': [1] * 8, 'weight': [0] * 8, 'intercept': 0}
        personalized = {**legacy, 'mean': [0] * 7, 'scale': [1] * 7, 'weight': [0] * 7,
                        'featureSet': 'purchase-cycle-v1'}
        data = {'asOf': '2026-05-28', 'purchaseDays': ['2026-05-01', '2026-05-08', '2026-05-20', '2026-05-20'],
                'models': {'purchase-forecast': legacy, 'churn-forecast': personalized}}
        result = predict(data)
        self.assertEqual(result['purchase-forecast'], 0.5)
        self.assertEqual(result['churn-forecast'], {'status': 'predicted', 'probability': 0.5,
                                                   'targetDate': '2026-06-08', 'cycleDays': 9.5, 'daysUntil': 11})
        reached = predict({**data, 'asOf': '2026-06-08'})['churn-forecast']
        self.assertEqual(reached, {**result['churn-forecast'], 'status': 'inactivity-reached',
                                   'probability': None, 'daysUntil': 0})
        self.assertEqual(predict({**data, 'models': {'churn-forecast': legacy}}), {'churn-forecast': 0.5})
        overflowing = {'asOf': '9999-12-09', 'purchaseDays': ['9999-10-10', '9999-11-09', '9999-12-09'],
                       'models': {'churn-forecast': personalized}}
        self.assertEqual(predict(overflowing), {})
        self.assertEqual(predict({**data, 'purchaseDays': data['purchaseDays'][:2]}), {})

    def test_purchase_at_the_target_prevents_inactivity_but_an_immature_outcome_is_excluded(self):
        cut = date(2026, 6, 1)
        prior = [cut - timedelta(days=days) for days in (28, 18, 8)]
        later_target = [cut - timedelta(days=days) for days in (100, 60, 20)]
        known = {
            'at-threshold': [*prior, cut + timedelta(days=12)],
            'after-threshold': [*prior, cut + timedelta(days=13)],
            'immature-even-if-returned': [*later_target, cut + timedelta(days=7)],
        }
        result = model.build_snapshots(known, cut + timedelta(days=30))[cut]
        self.assertEqual({case.customer: case.inactivity for case in result},
                         {'at-threshold': False, 'after-threshold': True, 'immature-even-if-returned': None})

    def test_training_uses_only_cases_whose_target_has_matured_at_that_cut(self):
        cutoff = date(2026, 8, 2)
        cycle = inactivity_features([cutoff - timedelta(days=days) for days in (90, 60, 30)], cutoff)
        mature = replace(cycle, target_date=cutoff)
        examples = [model.Observation(str(index), mature, bool(index % 2)) for index in range(40)]
        snapshots = {cutoff - timedelta(days=offset): examples for offset in (30, 60, 90)}
        snapshots[cutoff - timedelta(days=1)] = [model.Observation('future', cycle, False)]
        with patch.object(model, 'make_pipeline') as pipeline:
            self.assertIsNotNone(model.fit(snapshots, cutoff))
            _, labels = pipeline.return_value.fit.call_args.args
            self.assertEqual(len(labels), 120)
            self.assertEqual(sum(labels), 60)

    def test_short_history_does_not_create_an_artifact(self):
        result = model.forecast({'asOf': '2026-10-31', 'clients': ['new'], 'sales': [], 'trainOnly': True})
        self.assertIsNone(result['artifact'])
        self.assertEqual(result['evaluation']['testObservations'], 0)
        self.assertIsNone(result['evaluation']['comparison']['model']['brier'])


if __name__ == '__main__':
    unittest.main()
