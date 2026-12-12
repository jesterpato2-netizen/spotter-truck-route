from django.test import SimpleTestCase

from .risk import (
    adjust_wind_level,
    checkpoint_risk,
    rain_level,
    recommend,
    route_summary,
    snow_level,
    wind_level,
    wind_weight,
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
    def test_light_load_raises_wind_one_level(self):
        self.assertEqual(adjust_wind_level(1, 5_000), 2)
        self.assertEqual(adjust_wind_level(4, 5_000), 4)  # capped

    def test_heavy_load_lowers_wind_one_level(self):
        self.assertEqual(adjust_wind_level(2, 40_000), 1)
        self.assertEqual(adjust_wind_level(0, 40_000), 0)  # floor Low

    def test_mid_load_unchanged(self):
        self.assertEqual(adjust_wind_level(2, 10_000), 2)
        self.assertEqual(adjust_wind_level(2, 35_000), 2)

    def test_empty_trailer_wind_counts_double_in_score(self):
        self.assertEqual(wind_weight(0), 2.0)
        self.assertEqual(wind_weight(20_000), 1.0)
        empty = checkpoint_risk(40, 0, 0, 0)       # wind High=2, doubled
        loaded = checkpoint_risk(40, 0, 0, 20_000)  # wind High=2
        self.assertGreater(empty["score"], loaded["score"])
        self.assertEqual(empty["level"], 2)

    def test_checkpoint_level_is_worst_factor(self):
        self.assertEqual(checkpoint_risk(10, 0.6, 0, 20_000)["level"], 3)
        self.assertEqual(checkpoint_risk(10, 0, 3.5, 20_000)["level_name"], "No Travel")


class RecommendationTests(SimpleTestCase):
    def _summary(self, levels, hours):
        cps = [{"level": x, "score": float(x)} for x in levels]
        return route_summary(cps, hours)

    def test_no_travel_route_never_recommended_over_clean(self):
        summaries = [self._summary([4, 0, 0], 5), self._summary([2, 2, 2], 9)]
        self.assertEqual(recommend(summaries), 1)

    def test_fewest_severe_then_average_then_time(self):
        summaries = [self._summary([3, 0], 5), self._summary([2, 2], 9)]
        self.assertEqual(recommend(summaries), 1)
        summaries = [self._summary([1, 1], 9), self._summary([1, 1], 5)]
        self.assertEqual(recommend(summaries), 1)
