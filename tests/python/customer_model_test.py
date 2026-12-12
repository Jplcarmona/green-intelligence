import json
import unittest

from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from customer_model import forest_artifact, logistic_artifact, probability


class CustomerModelArtifactTests(unittest.TestCase):
    def setUp(self):
        self.features = [[i, i % 4, i / 3] for i in range(24)]
        self.outcomes = [i % 3 == 0 for i in range(24)]

    def assert_portable(self, model, export):
        model.fit(self.features, self.outcomes)
        artifact = json.loads(json.dumps(export(model)))
        observations = self.features + [[1.5, 2, 0.5], [30, 3, 11]]
        for row, expected in zip(observations, model.predict_proba(observations)[:, 1]):
            self.assertAlmostEqual(probability(artifact, row), expected, places=12)

    def test_forest_probabilities_after_json_round_trip(self):
        self.assert_portable(RandomForestClassifier(n_estimators=12, random_state=21), forest_artifact)

    def test_scaled_logistic_probabilities_after_json_round_trip(self):
        self.assert_portable(make_pipeline(StandardScaler(), LogisticRegression(C=0.5)), logistic_artifact)


if __name__ == '__main__':
    unittest.main()
