import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from urllib.request import urlopen

from server import StationHandler, build_project_results


class DashboardApiTests(unittest.TestCase):
    def test_project_results_follow_the_json_and_event_contracts(self):
        result = build_project_results({"customers": 100, "seed": 5})
        encoded = json.dumps(result, allow_nan=False)

        self.assertIn('"queue"', encoded)
        self.assertEqual(result["queue"]["params"]["selected_c"], 5)
        self.assertEqual(result["queue"]["recommended_c"], 5)
        self.assertEqual(len(result["inventory"]["hand_table"]), 25)
        self.assertEqual(len(result["events"]), 100)
        self.assertEqual(
            set(result["events"][0]),
            {"citizen_id", "arrival_min", "service_start_min", "service_end_min", "desk", "wait_min"},
        )

    def test_api_model_rejects_invalid_inventory_policy(self):
        with self.assertRaises(ValueError):
            build_project_results({"order_up_to": 5, "reorder_point": 5})

    def test_http_server_serves_dashboard_and_json_api(self):
        http_server = ThreadingHTTPServer(("127.0.0.1", 0), StationHandler)
        worker = threading.Thread(target=http_server.serve_forever)
        worker.start()
        base_url = f"http://127.0.0.1:{http_server.server_port}"
        try:
            with urlopen(f"{base_url}/", timeout=5) as response:
                page = response.read().decode("utf-8")
                self.assertEqual(response.status, 200)
                self.assertIn("Station Operations Model", page)
            with urlopen(f"{base_url}/api/health", timeout=5) as response:
                self.assertEqual(json.load(response), {"status": "ok"})
            with urlopen(f"{base_url}/api/export/results.json?customers=10", timeout=5) as response:
                self.assertIn('filename="results.json"', response.headers["Content-Disposition"])
                exported = json.load(response)
                self.assertEqual(len(exported["events"]), 10)
            with urlopen(f"{base_url}/api/export/events.csv?customers=10", timeout=5) as response:
                self.assertIn('filename="events.csv"', response.headers["Content-Disposition"])
                exported_csv = response.read().decode("utf-8")
                self.assertTrue(exported_csv.startswith("citizen_id,arrival_min,service_start_min"))
        finally:
            http_server.shutdown()
            http_server.server_close()
            worker.join(timeout=5)


if __name__ == "__main__":
    unittest.main()