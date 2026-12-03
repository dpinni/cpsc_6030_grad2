"""
Prepares the data for the D3 outcome matrix and error scatter (Use Case 2, final milestone).

Reads the course data (GT + LAP / Trackastra / LineageMapper), classifies every tracking
situation exactly like the Milestone 2 matplotlib prototype (outcome_matrix.py), and writes
the CSVs that script.js loads with d3.csv:

  data/outcome_counts.csv    one row per (model, cell line, sequence, situation, outcome)
                             with its count (same numbers as Milestone 2)
  data/outcome_examples.csv  up to MAX_EXAMPLES example cases per group, with frame, cell ID,
                             expected link and predicted link, for the click-a-cell details list
  data/error_points.csv      one row per wrong link (Wrong cell / Wrongly joined) for the error scatter
                             (Vis 3, error_scatter.ipynb): moved_px = how far the cell actually moved,
                             how_wrong_px = distance from the cell the model chose to the correct one

Usage:
    python prep_data.py CPSC4030_6030_data/
"""

import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd

MODELS = ["LAP", "Trackastra", "LineageMapper"]
ROWS = ["Moving", "New daughter", "Entered frame"]
COLS = ["Correct", "Wrong cell", "Missed link", "False division", "Wrongly joined"]
POSSIBLE = {
    "Moving": ["Correct", "Wrong cell", "Missed link", "False division"],
    "New daughter": ["Correct", "Wrongly joined"],
    "Entered frame": ["Correct", "Wrongly joined"],
}
MAX_EXAMPLES = 25  # per (model, cell line, sequence, situation, outcome)


def fld_of(path: Path) -> str:
    m = re.search(r"FLD_(\d+)", str(path))
    return f"FLD_{m.group(1)}" if m else path.stem


def collect(folder: Path) -> dict:
    """{(cell_line, FLD_n): csv path} for <folder>/<cell_line>/..."""
    found = {}
    for p in sorted(folder.rglob("*.csv")):
        rel = p.relative_to(folder)
        if len(rel.parts) < 2 or rel.name.startswith("._"):
            continue
        found[(rel.parts[0], fld_of(rel))] = p
    return found


def fmt_ids(ids) -> str:
    return ", ".join(str(i) for i in sorted(ids)) if ids else "none"


def classify(gt: pd.DataFrame, pred: pd.DataFrame) -> pd.DataFrame:
    """Same rules as the Milestone 2 prototype, plus expected/predicted text for each case."""
    links = pred.groupby(["frame_start", "source_cell_id"])["target_spot_id"].agg(frozenset)
    sources_into = pred.groupby(["frame_end", "target_spot_id"])["source_cell_id"].agg(frozenset)

    # Moving: does the model link the cell to the right next-frame cell?
    cont = gt[(gt["FUTURE_STATUS"] == "ok") & (gt["cell_lifecycle"] != "stationary")]
    rows = []
    for f, c, truth in zip(cont["frame_t"], cont["cell_id"], cont["target_spot_id"]):
        p = links.get((f, c), frozenset())
        if not p:
            outcome = "Missed link"
        elif truth not in p:
            outcome = "Wrong cell"
        elif len(p) > 1:
            outcome = "False division"
        else:
            outcome = "Correct"
        rows.append((int(f), int(c), "Moving", outcome, f"→ {int(truth)}", f"→ {fmt_ids(p)}"))

    # New daughter / Entered frame: a brand-new cell should not be joined to an existing track
    new = gt[(gt["NODE_TYPE"] == "daughter_cell") | (gt["cell_lifecycle"] == "move_in")]
    for f, c, node in zip(new["frame_t"], new["cell_id"], new["NODE_TYPE"]):
        cat = "New daughter" if node == "daughter_cell" else "Entered frame"
        src = sources_into.get((f, c), frozenset())
        outcome = "Wrongly joined" if src else "Correct"
        rows.append((int(f), int(c), cat, outcome, "new track (no link in)",
                     f"joined from {fmt_ids(src)}" if src else "new track (no link in)"))
    return pd.DataFrame(rows, columns=["frame", "cell", "category", "outcome", "expected", "predicted"])


def scatter_errors(gt: pd.DataFrame, pred: pd.DataFrame) -> pd.DataFrame:
    """One row per wrong link, with the two distances of the error scatter (error_scatter.ipynb).

    Uses the same rules as classify(), so the dots match the matrix's Wrong cell / Wrongly joined counts.
      Wrong cell (Moving):   x = the cell's GT step, y = chosen target <-> GT target
      New daughter joined:   x = parent -> daughter step, y = chosen source <-> real parent
      Entered frame joined:  x = the cell's own next step, y = length of the false link (source <-> cell)
    """
    links = pred.groupby(["frame_start", "source_cell_id"])["target_spot_id"].agg(frozenset)
    sources_into = pred.groupby(["frame_end", "target_spot_id"])["source_cell_id"].agg(frozenset)
    pos = dict(zip(gt["cell_id"], zip(gt["position_x_t"], gt["position_y_t"])))

    def dist(a, b):
        if a not in pos or b not in pos:
            return np.nan
        return float(np.hypot(pos[a][0] - pos[b][0], pos[a][1] - pos[b][1]))

    rows = []
    cont = gt[(gt["FUTURE_STATUS"] == "ok") & (gt["cell_lifecycle"] != "stationary")]
    for f, c, truth, step in zip(cont["frame_t"], cont["cell_id"], cont["target_spot_id"], cont["DISPLACEMENT"]):
        p = links.get((f, c), frozenset())
        if p and truth not in p:
            rows.append((int(f), int(c), "Moving", "Wrong cell", f"→ {int(truth)}", f"→ {fmt_ids(p)}",
                         step, dist(min(p), truth)))

    new = gt[(gt["NODE_TYPE"] == "daughter_cell") | (gt["cell_lifecycle"] == "move_in")]
    for f, c, node, parent, step in zip(new["frame_t"], new["cell_id"], new["NODE_TYPE"], new["PARENT_ID"],
                                        new["DISPLACEMENT"]):
        src = sources_into.get((f, c), frozenset())
        if not src:
            continue
        if node == "daughter_cell":
            cat, moved, how_wrong = "New daughter", dist(parent, c), dist(min(src), parent)
        else:
            cat, moved, how_wrong = "Entered frame", step, dist(min(src), c)
        rows.append((int(f), int(c), cat, "Wrongly joined", "new track (no link in)",
                     f"joined from {fmt_ids(src)}", moved, how_wrong))
    return pd.DataFrame(rows, columns=["frame", "cell", "category", "outcome", "expected", "predicted",
                                       "moved_px", "how_wrong_px"])


def main():
    if len(sys.argv) < 2:
        raise SystemExit("Usage: python prep_data.py CPSC4030_6030_data/")
    data_dir = Path(sys.argv[1])
    gt_files = collect(data_dir / "GT")
    model_files = {m: collect(data_dir / m) for m in MODELS}

    parts, scatter_parts = [], []
    for key, gt_path in gt_files.items():
        if not all(key in model_files[m] for m in MODELS):
            continue  # GT-only sequence: nothing to compare against
        gt = pd.read_csv(gt_path)
        for model in MODELS:
            pred = pd.read_csv(model_files[model][key])
            for target, fn in ((parts, classify), (scatter_parts, scatter_errors)):
                df = fn(gt, pred)
                df["model"], (df["cell_line"], df["sequence"]) = model, key
                target.append(df)
    if not parts:
        raise SystemExit("No matching GT/model files. Expected <Model>/<cell_line>/FLD_n/*.csv")
    long = pd.concat(parts, ignore_index=True)

    keys = ["model", "cell_line", "sequence", "category", "outcome"]
    out = Path("data")
    out.mkdir(exist_ok=True)

    counts = long.groupby(keys).size().rename("count").reset_index()
    counts.to_csv(out / "outcome_counts.csv", index=False)

    examples = (long.sort_values(keys + ["frame", "cell"])
                    .groupby(keys, group_keys=False).head(MAX_EXAMPLES))
    examples[keys + ["frame", "cell", "expected", "predicted"]].to_csv(out / "outcome_examples.csv", index=False)

    points = pd.concat(scatter_parts, ignore_index=True).dropna(subset=["moved_px", "how_wrong_px"])
    points = points.sort_values(keys + ["frame", "cell"]).reset_index(drop=True)
    points[["moved_px", "how_wrong_px"]] = points[["moved_px", "how_wrong_px"]].round(2)
    points[keys + ["frame", "cell", "expected", "predicted", "moved_px", "how_wrong_px"]].to_csv(
        out / "error_points.csv", index_label="case_id")

    per_model = long[long["model"] == MODELS[0]]
    print(f"Sequences: {counts[['cell_line', 'sequence']].drop_duplicates().shape[0]}   "
          f"situations per model: {len(per_model):,}")
    print(f"Wrote data/outcome_counts.csv ({len(counts)} rows) and "
          f"data/outcome_examples.csv ({len(examples):,} rows)")
    print(f"Wrote data/error_points.csv ({len(points):,} wrong links)")


if __name__ == "__main__":
    main()
