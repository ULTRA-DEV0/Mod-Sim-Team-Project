from __future__ import annotations

import heapq
import math
import random
from typing import Any, Sequence


def _validate_rate(value: float, name: str, allow_zero: bool = False) -> float:
    number = float(value)
    if not math.isfinite(number) or number < 0 or (number == 0 and not allow_zero):
        qualifier = "nonnegative" if allow_zero else "positive"
        raise ValueError(f"{name} must be a finite {qualifier} number")
    return number


def _validate_officers(officers: int) -> int:
    if isinstance(officers, bool) or not isinstance(officers, int) or officers < 1:
        raise ValueError("officers must be a positive integer")
    return officers


def mmc(arrival_rate: float, service_rate: float, officers: int) -> dict[str, float] | None:
    arrival_rate = _validate_rate(arrival_rate, "arrival_rate", allow_zero=True)
    service_rate = _validate_rate(service_rate, "service_rate")
    officers = _validate_officers(officers)

    offered_load = arrival_rate / service_rate
    utilization = arrival_rate / (officers * service_rate)
    if utilization >= 1:
        return None

    series_sum = 1.0
    term = 1.0
    for state in range(1, officers):
        term *= offered_load / state
        series_sum += term

    tail = 0.0
    if arrival_rate > 0:
        tail = term * offered_load / (officers * (1 - utilization))

    probability_empty = 1 / (series_sum + tail)
    probability_wait = tail * probability_empty
    queue_length = probability_wait * utilization / (1 - utilization)
    wait_hours = queue_length / arrival_rate if arrival_rate else 0.0

    return {
        "a": offered_load,
        "rho": utilization,
        "P0": probability_empty,
        "Pwait": probability_wait,
        "Lq": queue_length,
        "Wq": wait_hours,
        "L": queue_length + offered_load,
        "W": wait_hours + 1 / service_rate,
    }


def p_wait_more_than(
    measures: dict[str, float] | None,
    arrival_rate: float,
    service_rate: float,
    wait_hours: float,
) -> float | None:
    if measures is None:
        return None
    arrival_rate = _validate_rate(arrival_rate, "arrival_rate", allow_zero=True)
    service_rate = _validate_rate(service_rate, "service_rate")
    wait_hours = _validate_rate(wait_hours, "wait_hours", allow_zero=True)
    if arrival_rate == 0:
        return 0.0
    officers = round(arrival_rate / (service_rate * measures["rho"]))
    return measures["Pwait"] * math.exp(-(officers * service_rate - arrival_rate) * wait_hours)


def cost_analysis(
    arrival_rate: float,
    service_rate: float,
    officer_options: Sequence[int],
    waiting_cost_per_hour: float,
    officer_cost_per_hour: float,
    target_wait_min: float,
) -> dict[str, Any]:
    waiting_cost_per_hour = _validate_rate(waiting_cost_per_hour, "waiting_cost_per_hour", allow_zero=True)
    officer_cost_per_hour = _validate_rate(officer_cost_per_hour, "officer_cost_per_hour", allow_zero=True)
    target_wait_min = _validate_rate(target_wait_min, "target_wait_min", allow_zero=True)

    rows = []
    for officer_count in officer_options:
        measures = mmc(arrival_rate, service_rate, officer_count)
        if measures is None:
            rows.append({"c": officer_count, "stable": False})
            continue
        total_cost = waiting_cost_per_hour * measures["Lq"] + officer_count * officer_cost_per_hour
        rows.append(
            {
                "c": officer_count,
                "stable": True,
                **measures,
                "Wq_min": measures["Wq"] * 60,
                "TC_per_hour": total_cost,
                "meets_target": measures["Wq"] * 60 <= target_wait_min,
            }
        )

    eligible = [row for row in rows if row["stable"] and row["meets_target"]]
    recommended = min(eligible, key=lambda row: row["TC_per_hour"]) if eligible else None
    return {"rows": rows, "recommended_c": recommended["c"] if recommended else None}


def build_schedule(
    interarrival_times: Sequence[float],
    service_times: Sequence[float],
    officers: int = 1,
) -> list[dict[str, float | int]]:
    if len(interarrival_times) != len(service_times):
        raise ValueError("interarrival_times and service_times must have the same length")
    officers = _validate_officers(officers)

    arrivals = [float(value) for value in interarrival_times]
    services = [float(value) for value in service_times]
    if any(not math.isfinite(value) or value < 0 for value in arrivals):
        raise ValueError("interarrival_times must be finite and nonnegative")
    if any(not math.isfinite(value) or value <= 0 for value in services):
        raise ValueError("service_times must be finite and positive")

    available_servers = [(0.0, officer_id) for officer_id in range(1, officers + 1)]
    heapq.heapify(available_servers)
    arrival_time = 0.0
    schedule: list[dict[str, float | int]] = []

    for citizen_id, (interarrival, service_time) in enumerate(zip(arrivals, services), start=1):
        arrival_time += interarrival
        server_available, officer_id = heapq.heappop(available_servers)
        service_start = max(arrival_time, server_available)
        service_end = service_start + service_time
        wait_time = service_start - arrival_time
        schedule.append(
            {
                "citizen_id": citizen_id,
                "officer": officer_id,
                "interarrival_min": interarrival,
                "arrival_min": arrival_time,
                "service_min": service_time,
                "service_start_min": service_start,
                "wait_min": wait_time,
                "service_end_min": service_end,
                "time_in_system_min": wait_time + service_time,
                "officer_idle_min": max(0.0, arrival_time - server_available),
            }
        )
        heapq.heappush(available_servers, (service_end, officer_id))

    return schedule


def simulate_mmc(
    arrival_rate: float,
    service_rate: float,
    officers: int,
    customer_count: int,
    seed: int = 42,
    include_events: bool = False,
) -> dict[str, Any]:
    arrival_rate = _validate_rate(arrival_rate, "arrival_rate")
    service_rate = _validate_rate(service_rate, "service_rate")
    officers = _validate_officers(officers)
    if isinstance(customer_count, bool) or not isinstance(customer_count, int) or customer_count < 1:
        raise ValueError("customer_count must be a positive integer")

    generator = random.Random(seed)
    available_servers = [(0.0, officer_id) for officer_id in range(1, officers + 1)]
    heapq.heapify(available_servers)
    arrival_time = 0.0
    total_wait_hours = 0.0
    customers_waited = 0
    events: list[dict[str, float | int]] = []

    for citizen_id in range(1, customer_count + 1):
        interarrival = generator.expovariate(arrival_rate)
        arrival_time += interarrival
        service_time = generator.expovariate(service_rate)
        server_available, officer_id = heapq.heappop(available_servers)
        service_start = max(arrival_time, server_available)
        service_end = service_start + service_time
        wait_time = service_start - arrival_time
        total_wait_hours += wait_time
        customers_waited += wait_time > 0

        if include_events:
            events.append(
                {
                    "citizen_id": citizen_id,
                    "arrival_min": arrival_time * 60,
                    "service_start_min": service_start * 60,
                    "service_end_min": service_end * 60,
                    "desk": officer_id,
                    "wait_min": wait_time * 60,
                }
            )

        heapq.heappush(available_servers, (service_end, officer_id))

    mean_wait_hours = total_wait_hours / customer_count
    return {
        "rho": arrival_rate / (officers * service_rate),
        "Wq": mean_wait_hours,
        "Wq_min": mean_wait_hours * 60,
        "Lq": arrival_rate * mean_wait_hours,
        "Pwait": customers_waited / customer_count,
        "customers": customer_count,
        "stable": arrival_rate < officers * service_rate,
        "events": events if include_events else [],
    }


DEFAULT_DEMAND_TABLE = ((0, 10), (1, 30), (2, 60), (3, 85), (4, 100))
DEFAULT_LEAD_TABLE = ((1, 3), (2, 6), (3, 10))


def validate_queue(
    arrival_rate: float,
    service_rate: float,
    officers: int,
    customer_count: int = 20_000,
    repetitions: int = 10,
    seed: int = 1,
) -> dict[str, Any]:
    theoretical = mmc(arrival_rate, service_rate, officers)
    if theoretical is None:
        raise ValueError("a steady-state validation requires a stable queue")
    if isinstance(repetitions, bool) or not isinstance(repetitions, int) or repetitions < 2:
        raise ValueError("repetitions must be an integer of at least two")

    runs = [
        simulate_mmc(arrival_rate, service_rate, officers, customer_count, seed + run_index)
        for run_index in range(repetitions)
    ]
    wait_samples = [run["Wq_min"] for run in runs]
    mean_wait = sum(wait_samples) / repetitions
    margin = 1.96 * (sum((sample - mean_wait) ** 2 for sample in wait_samples) / (repetitions - 1)) ** 0.5 / repetitions**0.5
    lower_bound = max(0.0, mean_wait - margin)
    upper_bound = mean_wait + margin
    theoretical_wait = theoretical["Wq"] * 60
    error_percent = abs(mean_wait - theoretical_wait) / theoretical_wait * 100 if theoretical_wait else 0.0

    return {
        "theory_Wq_min": theoretical_wait,
        "simulation_Wq_min": mean_wait,
        "ci95_min": [lower_bound, upper_bound],
        "theory_inside_ci": lower_bound <= theoretical_wait <= upper_bound,
        "error_percent": error_percent,
        "runs": runs,
    }


def _validate_digit_table(table: Sequence[tuple[int, int]], top: int) -> None:
    if isinstance(top, bool) or not isinstance(top, int) or top < 1:
        raise ValueError("top must be a positive integer")
    if not table:
        raise ValueError("the random-digit table cannot be empty")
    previous_bound = 0
    for _, upper_bound in table:
        if isinstance(upper_bound, bool) or not isinstance(upper_bound, int):
            raise ValueError("random-digit upper bounds must be integers")
        if upper_bound <= previous_bound or upper_bound > top:
            raise ValueError("random-digit upper bounds must increase and not exceed top")
        previous_bound = upper_bound
    if previous_bound < top:
        raise ValueError("the final random-digit upper bound must cover top")


def lookup(random_digit: int, table: Sequence[tuple[int, int]], top: int = 100) -> int:
    _validate_digit_table(table, top)
    if isinstance(random_digit, bool) or not isinstance(random_digit, int) or not 0 <= random_digit <= top:
        raise ValueError(f"random_digit must be an integer from 0 to {top}")
    effective_digit = top if random_digit == 0 else random_digit
    for value, upper_bound in table:
        if effective_digit <= upper_bound:
            return value
    raise ValueError("random-digit table does not cover the supplied digit")


def _run_inventory_days(
    order_up_to: int,
    reorder_point: int,
    days: int,
    demand_table: Sequence[tuple[int, int]],
    lead_table: Sequence[tuple[int, int]],
    init_inv: int,
    init_order: int,
    seed: int,
    demand_random_digits: Sequence[int] | None,
    lead_random_digits: Sequence[int] | None,
    demand_top: int,
    lead_top: int,
    record: bool,
) -> dict[str, Any]:
    if order_up_to <= reorder_point or reorder_point < 0:
        raise ValueError("order_up_to must be greater than a nonnegative reorder_point")
    if days < 1 or init_inv < 0 or init_order < 0:
        raise ValueError("days, init_inv, and init_order must be nonnegative, with days positive")
    _validate_digit_table(demand_table, demand_top)
    _validate_digit_table(lead_table, lead_top)
    if demand_random_digits is not None and len(demand_random_digits) < days:
        raise ValueError(f"provide at least {days} demand random digits")

    generator = random.Random(seed)
    inventory = init_inv
    backlog = 0
    arrivals: dict[int, int] = {1: init_order} if init_order else {}
    demand_index = 0
    lead_index = 0
    sum_ending_inventory = 0
    total_shortage = 0
    shortage_days = 0
    rows: list[dict[str, int]] = []

    for day in range(1, days + 1):
        beginning_inventory = inventory
        demand_digit = (
            demand_random_digits[demand_index]
            if demand_random_digits is not None
            else generator.randint(1, demand_top)
        )
        demand_index += 1
        demand = lookup(demand_digit, demand_table, demand_top)
        due_demand = demand + backlog
        fulfilled = min(inventory, due_demand)
        inventory -= fulfilled
        backlog = due_demand - fulfilled
        shortage = backlog

        arrived = arrivals.pop(day, 0)
        inventory += arrived
        backlog_fulfilled = min(inventory, backlog)
        inventory -= backlog_fulfilled
        backlog -= backlog_fulfilled

        pipeline_quantity = sum(arrivals.values())
        inventory_position = inventory - backlog + pipeline_quantity
        order_quantity = 0
        lead_digit = 0
        lead_days = 0
        if inventory_position <= reorder_point:
            order_quantity = order_up_to - inventory_position
            if lead_random_digits is None:
                lead_digit = generator.randint(1, lead_top)
            else:
                if lead_index >= len(lead_random_digits):
                    raise ValueError("not enough lead-time random digits for the orders placed")
                lead_digit = lead_random_digits[lead_index]
            lead_index += 1
            lead_days = lookup(lead_digit, lead_table, lead_top)
            arrival_day = day + lead_days
            arrivals[arrival_day] = arrivals.get(arrival_day, 0) + order_quantity

        sum_ending_inventory += inventory
        total_shortage += shortage
        shortage_days += shortage > 0
        if record:
            rows.append(
                {
                    "day": day,
                    "cycle": (day - 1) // 5 + 1,
                    "begin": beginning_inventory,
                    "rd": demand_digit,
                    "demand": demand,
                    "end": inventory,
                    "shortage": shortage,
                    "arrived": arrived,
                    "order_q": order_quantity,
                    "rd_lead": lead_digit,
                    "lead_days": lead_days,
                }
            )

    return {
        "rows": rows,
        "days": days,
        "sum_end": sum_ending_inventory,
        "avg_end": sum_ending_inventory / days,
        "shortage_days": shortage_days,
        "shortage_days_pct": shortage_days / days * 100,
        "total_short": total_shortage,
        "avg_short": total_shortage / days,
    }


def run_MN(
    order_up_to: int,
    reorder_point: int,
    cycles: int = 5,
    demand_table: Sequence[tuple[int, int]] = DEFAULT_DEMAND_TABLE,
    lead_table: Sequence[tuple[int, int]] = DEFAULT_LEAD_TABLE,
    init_inv: int = 5,
    init_order: int = 0,
    seed: int = 42,
    demand_random_digits: Sequence[int] | None = None,
    lead_random_digits: Sequence[int] | None = None,
    days_per_cycle: int = 5,
    record: bool = True,
) -> dict[str, Any]:
    if isinstance(cycles, bool) or not isinstance(cycles, int) or cycles < 1:
        raise ValueError("cycles must be a positive integer")
    if isinstance(days_per_cycle, bool) or not isinstance(days_per_cycle, int) or days_per_cycle < 1:
        raise ValueError("days_per_cycle must be a positive integer")
    return _run_inventory_days(
        order_up_to,
        reorder_point,
        cycles * days_per_cycle,
        demand_table,
        lead_table,
        init_inv,
        init_order,
        seed,
        demand_random_digits,
        lead_random_digits,
        100,
        10,
        record,
    )


def long_run(
    order_up_to: int,
    reorder_point: int,
    days: int = 100_000,
    seed: int = 42,
    demand_table: Sequence[tuple[int, int]] = DEFAULT_DEMAND_TABLE,
    lead_table: Sequence[tuple[int, int]] = DEFAULT_LEAD_TABLE,
) -> dict[str, Any]:
    return _run_inventory_days(
        order_up_to,
        reorder_point,
        days,
        demand_table,
        lead_table,
        order_up_to,
        0,
        seed,
        None,
        None,
        100,
        10,
        False,
    )


def optimise_MN(
    order_up_to_options: Sequence[int],
    reorder_point_options: Sequence[int],
    days: int,
    holding_cost: float,
    order_cost: float,
    shortage_cost: float,
    seed: int = 42,
    demand_table: Sequence[tuple[int, int]] = DEFAULT_DEMAND_TABLE,
    lead_table: Sequence[tuple[int, int]] = DEFAULT_LEAD_TABLE,
) -> dict[str, Any]:
    holding_cost = _validate_rate(holding_cost, "holding_cost", allow_zero=True)
    order_cost = _validate_rate(order_cost, "order_cost", allow_zero=True)
    shortage_cost = _validate_rate(shortage_cost, "shortage_cost", allow_zero=True)
    rows = []
    for order_up_to in order_up_to_options:
        for reorder_point in reorder_point_options:
            if reorder_point <= 0 or order_up_to <= reorder_point:
                continue
            result = long_run(order_up_to, reorder_point, days, seed, demand_table, lead_table)
            total_cost = (
                holding_cost * result["avg_end"]
                + order_cost / reorder_point
                + shortage_cost * result["avg_short"]
            )
            rows.append(
                {
                    "M": order_up_to,
                    "N": reorder_point,
                    "cost_per_day": total_cost,
                    "avg_end": result["avg_end"],
                    "avg_short": result["avg_short"],
                    "shortage_days_pct": result["shortage_days_pct"],
                }
            )
    best = min(rows, key=lambda row: row["cost_per_day"]) if rows else None
    return {"grid": rows, "best": best}


def newsvendor(
    demand_distribution: Sequence[tuple[int, float]],
    order_options: Sequence[int],
    unit_cost: float,
    shortage_cost: float,
    salvage_value: float = 0.0,
) -> dict[str, Any]:
    unit_cost = _validate_rate(unit_cost, "unit_cost", allow_zero=True)
    shortage_cost = _validate_rate(shortage_cost, "shortage_cost", allow_zero=True)
    salvage_value = _validate_rate(salvage_value, "salvage_value", allow_zero=True)
    probability_total = sum(probability for _, probability in demand_distribution)
    if not demand_distribution or not math.isclose(probability_total, 1.0, abs_tol=1e-9):
        raise ValueError("demand probabilities must sum to 1")

    rows = []
    for quantity in order_options:
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 0:
            raise ValueError("order_options must contain nonnegative integers")
        expected_cost = sum(
            probability
            * (quantity * unit_cost + max(demand - quantity, 0) * shortage_cost - max(quantity - demand, 0) * salvage_value)
            for demand, probability in demand_distribution
        )
        rows.append({"quantity": quantity, "expected_cost": expected_cost})
    best = min(rows, key=lambda row: row["expected_cost"]) if rows else None
    denominator = shortage_cost + unit_cost - salvage_value
    critical_ratio = shortage_cost / denominator if denominator > 0 else None
    return {"rows": rows, "best": best, "critical_ratio": critical_ratio}


def qr_policy(
    daily_demand: float,
    lead_days: float,
    z: float,
    order_cost: float,
    annual_holding_cost: float,
    working_days: int = 250,
) -> dict[str, float]:
    daily_demand = _validate_rate(daily_demand, "daily_demand")
    lead_days = _validate_rate(lead_days, "lead_days")
    z = _validate_rate(z, "z", allow_zero=True)
    order_cost = _validate_rate(order_cost, "order_cost")
    annual_holding_cost = _validate_rate(annual_holding_cost, "annual_holding_cost")
    if isinstance(working_days, bool) or not isinstance(working_days, int) or working_days < 1:
        raise ValueError("working_days must be a positive integer")

    mean_lead_demand = daily_demand * lead_days
    sigma_lead_demand = math.sqrt(mean_lead_demand)
    reorder_point = mean_lead_demand + z * sigma_lead_demand
    annual_demand = daily_demand * working_days
    order_quantity = math.sqrt(2 * annual_demand * order_cost / annual_holding_cost)
    return {
        "Q": order_quantity,
        "R": reorder_point,
        "mean_lead_demand": mean_lead_demand,
        "sigma_lead_demand": sigma_lead_demand,
    }