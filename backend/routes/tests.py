from django.test import SimpleTestCase

from .risk import (
    adjust_wind_level,
    checkpoint_risk,
    rain_level,
    recommend,
    route_summary,
    snow_level,
    wind_level,
)


class ThresholdTests(SimpleTestCase):
    def test_wind_just_below_and_above(self):
        cases = [(24.9, 0), (25, 1), (34.9, 1), (35, 2), (44.9, 2),
                 (45, 3), (54.9, 3), (55, 4), (80, 4), (0, 0)]
        for value, expected in cases:
            self.assertEqual(wind_level(value), expected, value)

    def test_rain_just_below_and_above(self):
        cases = [(0.09, 0), (0.10, 1), (0.24, 1), (0.25, 2), (0.49, 2),
                 (0.50, 3), (1.00, 3), (1.01, 4)]
        for value, expected in cases:
            self.assertEqual(rain_level(value), expected, value)

    def test_snow_just_below_and_above(self):
        cases = [(0.49, 0), (0.5, 1), (0.99, 1), (1.0, 2), (1.99, 2),
                 (2.0, 3), (3.0, 3), (3.01, 4)]
        for value, expected in cases:
            self.assertEqual(snow_level(value), expected, value)


class LoadRuleTests(SimpleTestCase):
    def test_over_40000_escalates_moderate_and_high_wind(self):
        self.assertEqual(adjust_wind_level(1, 40_001), 2)  # 25-34 mph -> High
        self.assertEqual(adjust_wind_level(2, 45_000), 3)  # 35-44 mph -> Severe

    def test_no_escalation_at_or_below_40000(self):
        self.assertEqual(adjust_wind_level(1, 40_000), 1)
        self.assertEqual(adjust_wind_level(2, 20_000), 2)
        self.assertEqual(adjust_wind_level(2, 0), 2)

    def test_no_escalation_outside_moderate_high_bands(self):
        self.assertEqual(adjust_wind_level(0, 45_000), 0)
        self.assertEqual(adjust_wind_level(3, 45_000), 3)
        self.assertEqual(adjust_wind_level(4, 45_000), 4)

    def test_checkpoint_level_is_worst_factor(self):
        self.assertEqual(checkpoint_risk(10, 0.6, 0, 20_000)["level"], 3)
        self.assertEqual(checkpoint_risk(10, 0, 3.5, 20_000)["level_name"], "No Travel")
        self.assertEqual(checkpoint_risk(30, 0, 0, 45_000)["level_name"], "High")


class RecommendationTests(SimpleTestCase):
    def _summary(self, levels, hours):
        cps = [{"level": x, "score": float(x), "mile": i * 25} for i, x in enumerate(levels)]
        return route_summary(cps, hours)

    def test_no_travel_route_never_recommended_over_clean(self):
        summaries = [self._summary([4, 0, 0], 5), self._summary([2, 2, 2], 9)]
        self.assertEqual(recommend(summaries), 1)

    def test_fewest_severe_then_average_then_time(self):
        summaries = [self._summary([3, 0], 5), self._summary([2, 2], 9)]
        self.assertEqual(recommend(summaries), 1)
        summaries = [self._summary([1, 1], 9), self._summary([1, 1], 5)]
        self.assertEqual(recommend(summaries), 1)
