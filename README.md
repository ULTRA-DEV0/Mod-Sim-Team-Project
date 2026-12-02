# Police Station Operations Model

A dependency-free discrete-event and operations-research project. The Python engine is separated from the browser interface and JSON API so the calculations can be tested independently.

## Run

From this directory, run:

```powershell
python server.py
```

Open `http://127.0.0.1:8000`. Python 3.10 or newer is required. No third-party packages are needed.

Run the checks with:

```powershell
python -m unittest -v test_engine test_server
```

## Views

- **Incident queue:** M/M/c steady-state measures, Erlang-C wait probability, a seeded FIFO simulation, staffing-cost comparison, and the 10-citizen assignment schedule.
- **Supply inventory:** (M,N) periodic-review simulation with backlog, random-digit lookup, hand-run ledger, long-run estimates, and policy-cost search.
- **Model validation:** compares analytical M/M/c waiting time with repeated seeded simulations and displays a 95% confidence interval.
- **Live station:** switch between an interactive Three.js station scene and the 2D floor plan. The cutaway includes tiled floors, event-triggered sliding entry doors, a security arch, glass incident-report windows, staffed desks with keyboards and case files, linked waiting chairs, queue barriers and floor directions, community notices, CCTV, a patrol-zone map, a live "Now Serving" board, and a secure interview room with an access reader and camera. Visitors walk from the doorway to the queue, approach a service window, gesture during service, then exit; officers type and glance around. NPC clothing varies while state markers distinguish waiting, service, and completed visitors. Playback starts at 0.1x and can be adjusted from 0.1x to 3.0x without changing model event data. Use **Reset view** to restore the full lobby camera framing.

Download `results.json` and `events.csv` from the top-right controls. The results object follows the queue, inventory, and event fields in the supplied data-contract spreadsheet.

The 3D view loads Three.js r179 and OrbitControls from jsDelivr, so an internet connection is needed for that view. If the CDN or WebGL is unavailable, the page falls back to the 2D plan.

## Model Notes

Queue arrival and service rates are per hour. The analytical engine stores waiting and system times in hours; the dashboard labels displayed waits in minutes. Citizens join one FIFO line for identical officers. Steady-state measures are omitted when utilization is at least 1.

The inventory policy uses **M** as the order-up-to level and **N** as the reorder point, with backlog carried forward. Receipts post at the end of their lead-time day. The source material includes lookup examples (demand digits 57 and 95 map to 2 and 4; lead digit 9 maps to 3 days) but does not include the full probability tables or the 25-day random-digit sequence. The interface supplies editable example tables that satisfy those examples; their results are illustrative, not a reconstruction of the missing guide table.

The queue assignment’s supplied worked totals conflict with its own inputs and recurrence. With the provided interarrival values, cumulative arrival times are 0, 4, 9, 18, 26, 34, 48, 63, 80, and 98 minutes. Applying `Start(n) = max(Arrival(n), End(n−1))` gives 3 total waiting minutes and a final service end at minute 103. The dashboard displays that recalculated schedule.

The original source files were not present in the supplied project directory; only Python 3.14 bytecode caches remained. The readable engine and tests in this project replace those unrecoverable source files.