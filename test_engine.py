import math
import unittest

from engine import (
    DEFAULT_DEMAND_TABLE,
    DEFAULT_LEAD_TABLE,
    build_schedule,
    cost_analysis,
    long_run,
    lookup,
    mmc,
    newsvendor,
    optimise_MN,
    p_wait_more_than,
    qr_policy,
    run_MN,
    simulate_mmc,
    validate_queue,
)


class QueueModelTests(unittest.TestCase):
    def test_assignment_schedule_uses_cumulative_interarrivals(self):
        schedule = build_schedule(
            [0, 4, 5, 9, 8, 8, 14, 15, 17, 18],
            [6, 4, 5, 3, 2, 7, 4, 6, 3, 5],
        )

        self.assertEqual([row["arrival_min"] for row in schedule], [0, 4, 9, 18, 26, 34, 48, 63, 80, 98])
        self.assertEqual([row["wait_min"] for row in schedule], [0, 2, 1, 0, 0, 0, 0, 0, 0, 0])
        self.assertEqual([row["service_end_min"] for row in schedule], [6, 10, 15, 21, 28, 41, 52, 69, 83, 103])
        self.assertEqual(sum(row["service_min"] for row in schedule), 45)
        self.assertEqual(sum(row["wait_min"] for row in schedule), 3)

    def test_two_officers_take_earliest_available_server(self):
        schedule = build_schedule([0, 1, 1], [3, 2, 1], officers=2)

        self.assertEqual([row["officer"] for row in schedule], [1, 2, 1])
        self.assertEqual([row["wait_min"] for row in schedule], [0, 0, 1])

    def test_mmc_matches_project_guide_and_stays_in_hours(self):
        measures = mmc(12, 4, 5)

        self.assertIsNotNone(measures)
        assert measures is not None
        self.assertAlmostEqual(measures["rho"], 0.6, places=12)
        self.assertAlmostEqual(measures["P0"], 0.04665, places=4)
        self.assertAlmostEqual(measures["Wq"] * 60, 1.7711, places=3)
        self.assertAlmostEqual(measures["W"] * 60, 16.7711, places=3)

    def test_unstable_queue_has_no_steady_state(self):
        self.assertIsNone(mmc(12, 4, 3))

    def test_probability_of_waiting_more_than_five_minutes(self):
        measures = mmc(12, 4, 5)
        probability = p_wait_more_than(measures, 12, 4, 5 / 60)

        self.assertIsNotNone(probability)
        assert probability is not None
        self.assertAlmostEqual(probability, 0.1212, places=3)

    def test_cost_recommendation_matches_project_guide(self):
        result = cost_analysis(12, 4, [4, 5, 6], 100, 80, 5)

        self.assertEqual(result["recommended_c"], 5)
        costs = {row["c"]: row["TC_per_hour"] for row in result["rows"]}
        self.assertAlmostEqual(costs[4], 472.8, places=1)
        self.assertAlmostEqual(costs[5], 435.4, places=1)
        self.assertAlmostEqual(costs[6], 489.9, places=1)

    def test_simulation_is_seeded_and_emits_animation_events(self):
        first = simulate_mmc(12, 4, 5, 5000, seed=7, include_events=True)
        second = simulate_mmc(12, 4, 5, 5000, seed=7, include_events=True)

        self.assertEqual(first, second)
        self.assertEqual(len(first["events"]), 5000)
        self.assertTrue(math.isclose(first["Wq_min"], second["Wq_min"]))

    def test_schedule_rejects_mismatched_inputs(self):
        with self.assertRaises(ValueError):
            build_schedule([0, 1], [2])

    def test_inventory_digit_lookup_handles_reference_examples_and_zero(self):
        self.assertEqual(lookup(57, DEFAULT_DEMAND_TABLE), 2)
        self.assertEqual(lookup(95, DEFAULT_DEMAND_TABLE), 4)
        self.assertEqual(lookup(9, DEFAULT_LEAD_TABLE, top=10), 3)
        self.assertEqual(lookup(0, DEFAULT_DEMAND_TABLE), lookup(100, DEFAULT_DEMAND_TABLE))

    def test_inventory_hand_run_records_all_days_and_is_reproducible(self):
        first = run_MN(12, 5, cycles=5, seed=31)
        second = run_MN(12, 5, cycles=5, seed=31)

        self.assertEqual(first, second)
        self.assertEqual(len(first["rows"]), 25)
        self.assertEqual(first["days"], 25)
        self.assertGreaterEqual(first["sum_end"], 0)
        self.assertGreaterEqual(first["shortage_days"], 0)

    def test_inventory_random_digit_table_rejects_incomplete_inputs(self):
        with self.assertRaises(ValueError):
            run_MN(12, 5, cycles=1, demand_random_digits=[1])

    def test_long_run_and_policy_optimisation_return_finite_costs(self):
        result = long_run(12, 5, days=2000, seed=4)
        optimum = optimise_MN([12, 14], [4, 5], 1000, 1, 20, 10, seed=4)

        self.assertEqual(result["days"], 2000)
        self.assertTrue(math.isfinite(result["avg_end"]))
        self.assertIsNotNone(optimum["best"])
        self.assertTrue(math.isfinite(optimum["best"]["cost_per_day"]))

    def test_newsvendor_and_qr_models_return_recommendations(self):
        newsvendor_result = newsvendor([(0, 0.25), (1, 0.5), (2, 0.25)], [0, 1, 2], 2, 5)
        reorder_result = qr_policy(1, 4, 1.65, 20, 40)

        self.assertEqual(newsvendor_result["best"]["quantity"], 1)
        self.assertAlmostEqual(newsvendor_result["critical_ratio"], 5 / 7)
        self.assertAlmostEqual(reorder_result["R"], 4 + 1.65 * 2)
        self.assertGreater(reorder_result["Q"], 0)

    def test_queue_validation_returns_a_confidence_interval(self):
        result = validate_queue(12, 4, 5, customer_count=3000, repetitions=4, seed=10)

        self.assertEqual(len(result["ci95_min"]), 2)
        self.assertLessEqual(result["ci95_min"][0], result["ci95_min"][1])
        self.assertGreaterEqual(result["error_percent"], 0)


if __name__ == "__main__":
    unittest.main()