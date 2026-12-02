from __future__ import annotations

import argparse
import csv
import io
import json
import math
import mimetypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from typing import Any

from engine import (
    DEFAULT_DEMAND_TABLE,
    DEFAULT_LEAD_TABLE,
    build_schedule,
    cost_analysis,
    long_run,
    mmc,
    optimise_MN,
    run_MN,
    simulate_mmc,
    validate_queue,
)


ROOT = Path(__file__).resolve().parent
WEB_ROOT = ROOT / "web"
ASSIGNMENT_INTERARRIVALS = [0, 4, 5, 9, 8, 8, 14, 15, 17, 18]
ASSIGNMENT_SERVICE_TIMES = [6, 4, 5, 3, 2, 7, 4, 6, 3, 5]
DEFAULTS: dict[str, Any] = {
    "arrival_rate": 12.0,
    "service_rate": 4.0,
    "officers": 5,
    "customers": 500,
    "seed": 42,
    "order_up_to": 12,
    "reorder_point": 5,
    "cycles": 5,
    "init_inv": 5,
    "init_order": 0,
    "demand_values": [value for value, _ in DEFAULT_DEMAND_TABLE],
    "demand_bounds": [bound for _, bound in DEFAULT_DEMAND_TABLE],
    "lead_values": [value for value, _ in DEFAULT_LEAD_TABLE],
    "lead_bounds": [bound for _, bound in DEFAULT_LEAD_TABLE],
    "demand_digits": [],
    "lead_digits": [],
}


def _read_int(config: dict[str, Any], name: str, minimum: int, maximum: int) -> int:
    try:
        value = int(config.get(name, DEFAULTS[name]))
    except (TypeError, ValueError) as error:
        raise ValueError(f"{name} must be an integer") from error
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


def _read_float(config: dict[str, Any], name: str, minimum: float, maximum: float) -> float:
    try:
        value = float(config.get(name, DEFAULTS[name]))
    except (TypeError, ValueError) as error:
        raise ValueError(f"{name} must be a number") from error
    if not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum:g} and {maximum:g}")
    return value


def _read_integer_list(config: dict[str, Any], name: str, defaults: list[int]) -> list[int]:
    raw_value = config.get(name, defaults)
    if isinstance(raw_value, str):
        raw_items = raw_value.replace(";", ",").replace(" ", ",").split(",")
        try:
            values = [int(item) for item in raw_items if item.strip()]
        except ValueError as error:
            raise ValueError(f"{name} must contain comma-separated integers") from error
    elif isinstance(raw_value, list):
        try:
            values = [int(item) for item in raw_value]
        except (TypeError, ValueError) as error:
            raise ValueError(f"{name} must contain integers") from error
    else:
        raise ValueError(f"{name} must be a list of integers")
    if not values:
        raise ValueError(f"{name} cannot be empty")
    return values


def _read_optional_digits(config: dict[str, Any], name: str) -> list[int] | None:
    raw_value = config.get(name, [])
    if isinstance(raw_value, str):
        raw_items = raw_value.replace(";", ",").replace(" ", ",").split(",")
        try:
            values = [int(item) for item in raw_items if item.strip()]
        except ValueError as error:
            raise ValueError(f"{name} must contain comma-separated random digits") from error
    elif isinstance(raw_value, list):
        try:
            values = [int(item) for item in raw_value]
        except (TypeError, ValueError) as error:
            raise ValueError(f"{name} must contain integers") from error
    else:
        raise ValueError(f"{name} must be a list of random digits")
    return values or None


def _make_table(config: dict[str, Any], name: str, default_table: tuple[tuple[int, int], ...]) -> tuple[tuple[int, int], ...]:
    values = _read_integer_list(config, f"{name}_values", [value for value, _ in default_table])
    bounds = _read_integer_list(config, f"{name}_bounds", [bound for _, bound in default_table])
    if len(values) != len(bounds):
        raise ValueError(f"{name}_values and {name}_bounds must have the same number of entries")
    return tuple(zip(values, bounds))


def build_project_results(config: dict[str, Any] | None = None) -> dict[str, Any]:
    config = config or {}
    arrival_rate = _read_float(config, "arrival_rate", 0.1, 100.0)
    service_rate = _read_float(config, "service_rate", 0.1, 100.0)
    officers = _read_int(config, "officers", 1, 20)
    customers = _read_int(config, "customers", 10, 5000)
    seed = _read_int(config, "seed", 0, 2_147_483_647)
    order_up_to = _read_int(config, "order_up_to", 2, 100)
    reorder_point = _read_int(config, "reorder_point", 1, 99)
    cycles = _read_int(config, "cycles", 1, 20)
    init_inv = _read_int(config, "init_inv", 0, 200)
    init_order = _read_int(config, "init_order", 0, 200)
    if reorder_point >= order_up_to:
        raise ValueError("order_up_to must be greater than reorder_point")

    demand_table = _make_table(config, "demand", DEFAULT_DEMAND_TABLE)
    lead_table = _make_table(config, "lead", DEFAULT_LEAD_TABLE)
    demand_digits = _read_optional_digits(config, "demand_digits")
    lead_digits = _read_optional_digits(config, "lead_digits")

    officer_options = list(range(1, 11))
    cost_result = cost_analysis(arrival_rate, service_rate, officer_options, 100, 80, 5)
    current_theory = mmc(arrival_rate, service_rate, officers)
    simulation = simulate_mmc(arrival_rate, service_rate, officers, customers, seed, include_events=True)
    validation = None
    if current_theory is not None:
        validation = validate_queue(
            arrival_rate,
            service_rate,
            officers,
            customer_count=min(customers, 10_000),
            repetitions=5,
            seed=seed,
        )

    hand_result = run_MN(
        order_up_to,
        reorder_point,
        cycles,
        demand_table,
        lead_table,
        init_inv,
        init_order,
        seed,
        demand_digits,
        lead_digits,
    )
    long_result = long_run(order_up_to, reorder_point, 10_000, seed, demand_table, lead_table)
    order_options = sorted({max(2, order_up_to - 4), order_up_to, min(100, order_up_to + 4)})
    reorder_options = sorted({max(1, reorder_point - 2), reorder_point, min(99, reorder_point + 2)})
    inventory_costs = optimise_MN(
        order_options,
        reorder_options,
        3_000,
        1,
        100,
        50,
        seed,
        demand_table,
        lead_table,
    )

    return {
        "queue": {
            "params": {
                "lam": arrival_rate,
                "mu": service_rate,
                "hours": 12,
                "Cw": 100,
                "Cs": 80,
                "target_wq_min": 5,
                "selected_c": officers,
            },
            "by_c": cost_result["rows"],
            "recommended_c": cost_result["recommended_c"],
            "current": current_theory,
            "simulation": simulation,
            "validation": validation,
            "assignment": build_schedule(ASSIGNMENT_INTERARRIVALS, ASSIGNMENT_SERVICE_TIMES),
        },
        "inventory": {
            "params": {
                "M": order_up_to,
                "N": reorder_point,
                "cycles": cycles,
                "init_inv": init_inv,
                "init_order": init_order,
                "demand_table": list(demand_table),
                "lead_table": list(lead_table),
                "h": 1,
                "K": 100,
                "pi": 50,
            },
            "hand_table": hand_result["rows"],
            "hand_summary": {
                "sum_end": hand_result["sum_end"],
                "avg_end": hand_result["avg_end"],
                "shortage_days": hand_result["shortage_days"],
                "days": hand_result["days"],
                "total_short": hand_result["total_short"],
            },
            "long_run": {
                "avg_end": long_result["avg_end"],
                "shortage_days_pct": long_result["shortage_days_pct"],
                "days": long_result["days"],
            },
            "grid": inventory_costs["grid"],
            "best": inventory_costs["best"],
        },
        "events": simulation["events"],
        "assumptions": [
            "Citizens arrive as a Poisson process and service times are exponential.",
            "The incident-report desk uses one FIFO line and identical officers; the queue has unlimited capacity.",
            "Steady-state queue metrics are shown only when arrival demand is below total service capacity.",
            "The included demand and lead-time digit tables are editable examples; the supplied material did not include the guide's original tables or random-digit sequence.",
            "An inventory order is received at the end of its lead-time day; unmet demand is backlogged.",
        ],
    }


class StationHandler(BaseHTTPRequestHandler):
    server_version = "StationSimulation/1.0"

    def do_GET(self) -> None:
        request = urlsplit(self.path)
        if request.path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if request.path == "/api/health":
            self._send_json({"status": "ok"})
            return
        if request.path in {"/api/export/results.json", "/api/export/events.csv"}:
            config = {name: values[-1] for name, values in parse_qs(request.query).items()}
            try:
                payload = build_project_results(config)
            except ValueError as error:
                self._send_json({"error": str(error)}, status=400)
                return
            if request.path.endswith("results.json"):
                content = json.dumps(payload, indent=2, allow_nan=False).encode("utf-8")
                self._send_attachment(content, "application/json; charset=utf-8", "results.json")
            else:
                output = io.StringIO(newline="")
                columns = ["citizen_id", "arrival_min", "service_start_min", "service_end_min", "desk", "wait_min"]
                writer = csv.DictWriter(output, fieldnames=columns, lineterminator="\r\n")
                writer.writeheader()
                writer.writerows(payload["events"])
                self._send_attachment(output.getvalue().encode("utf-8"), "text/csv; charset=utf-8", "events.csv")
            return
        if request.path == "/api/run":
            config = {name: values[-1] for name, values in parse_qs(request.query).items()}
            try:
                self._send_json(build_project_results(config))
            except ValueError as error:
                self._send_json({"error": str(error)}, status=400)
            return

        relative_path = "index.html" if request.path == "/" else request.path.lstrip("/")
        file_path = (WEB_ROOT / relative_path).resolve()
        if not file_path.is_relative_to(WEB_ROOT.resolve()) or not file_path.is_file():
            self.send_error(404)
            return
        content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        content = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def _send_json(self, payload: dict[str, Any], status: int = 200) -> None:
        content = json.dumps(payload, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def _send_attachment(self, content: bytes, content_type: str, filename: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, format_string: str, *args: Any) -> None:
        print(f"{self.address_string()} - {format_string % args}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve the police-station simulation dashboard")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    with ThreadingHTTPServer((args.host, args.port), StationHandler) as server:
        print(f"Police Station Simulation running at http://{args.host}:{server.server_port}")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nServer stopped")


if __name__ == "__main__":
    main()