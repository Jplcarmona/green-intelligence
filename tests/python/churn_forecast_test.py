import unittest
from datetime import date, timedelta
from unittest.mock import patch

import churn_forecast as churn


class ChurnForecastTests(unittest.TestCase):
    def test_eligibility_requires_three_days_and_includes_the_90_day_boundary(self):
        cut = date(2026, 8, 2)
        dates = [cut - timedelta(days=days) for days in (150, 120, 90, -1)]
        features, last, index = churn.feature_vector(dates, cut)
        self.assertEqual((features[0], features[2], last, index), (90, 1, dates[2], 3))
        self.assertIsNone(churn.feature_vector(dates, dates[2] - timedelta(days=1)))
        self.assertIsNone(churn.feature_vector(dates[:3], cut + timedelta(days=1)))

    def test_purchase_at_exactly_90_days_prevents_a_churn_label(self):
        cut = date(2026, 5, 4)
        prior = [cut - timedelta(days=days) for days in (180, 75, 10)]
        known = {
            'returned': [*prior, cut + churn.HORIZON],
            'late': [*prior, cut + churn.HORIZON + timedelta(days=1)],
        }
        events = churn.build_snapshots(known, cut + 2 * churn.HORIZON)[cut]
        self.assertEqual({case.customer: case.churn for case in events}, {'returned': False, 'late': True})

    def test_training_excludes_immature_labels_and_abstains_if_positives_are_repeated(self):
        cut = date(2026, 8, 2)
        features = (30, 1, 2, 3, 1, 5)
        cases = [churn.Observation(str(index), features, bool(index % 2)) for index in range(40)]
        snapshots = {cut - churn.HORIZON - offset * churn.SNAPSHOT_STEP: cases for offset in range(3)}
        snapshots[cut - churn.HORIZON + timedelta(days=1)] = [churn.Observation('future', (18,), True)]
        with patch.object(churn, 'make_pipeline') as pipeline:
            self.assertIsNotNone(churn.fit(snapshots, cut))
            inputs, labels = pipeline.return_value.fit.call_args.args
            self.assertEqual(inputs, [features] * 120)
            self.assertEqual(sum(labels), 60)

        repeated = [case for case in cases if not case.churn] * 2 + [cases[1]] * 20
        self.assertIsNone(churn.fit({day: repeated for day in snapshots}, cut))

    def test_future_or_duplicate_sales_do_not_change_results_or_inference_population(self):
        cutoff = date(2026, 10, 31)
        start = cutoff - timedelta(days=660)
        sales = []
        for index in range(24):
            for offset in range(0, 661, 30):
                day = (start + timedelta(days=offset)).isoformat()
                sales.append({'clientId': f'returning-{index}', 'date': day})
                if offset % 240 < 120:
                    sales.append({'clientId': f'intermittent-{index}', 'date': day})

        payload = {'asOf': cutoff.isoformat(), 'clients': ['returning-0', 'insufficient'], 'sales': sales}
        result = churn.forecast(payload)
        self.assertEqual([row['cliente_id'] for row in result['rows']], ['returning-0'])
        self.assertEqual(result['evaluation']['unscored'], 1)
        self.assertGreater(result['evaluation']['testObservations'], 0)
        self.assertTrue(0 <= result['rows'][0]['probabilidad'] <= 1)
        cuts = [date.fromisoformat(cut) for cut in result['evaluation']['testCuts']]
        self.assertGreaterEqual(len(cuts), 2)
        self.assertTrue(all(later - earlier >= churn.HORIZON for earlier, later in zip(cuts, cuts[1:])))

        duplicate = sales[0]
        future = {'clientId': 'insufficient', 'date': (cutoff + timedelta(days=1)).isoformat()}
        self.assertEqual(result, churn.forecast({**payload, 'sales': [*sales, duplicate, future]}))
        self.assertEqual(result['evaluation']['comparison'],
                         churn.forecast({**payload, 'clients': []})['evaluation']['comparison'])

    def test_empty_historical_cut_has_no_scores_or_metrics(self):
        result = churn.forecast({'asOf': '0001-01-01', 'clients': ['new'], 'sales': []})
        self.assertEqual(result['rows'], [])
        self.assertEqual(result['evaluation']['through'], '0001-04-01')
        self.assertEqual(result['evaluation']['unscored'], 1)
        self.assertEqual(result['evaluation']['testObservations'], 0)
        self.assertTrue(all(value is None for metrics in result['evaluation']['comparison'].values()
                            for value in metrics.values()))


if __name__ == '__main__':
    unittest.main()
