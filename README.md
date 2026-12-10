# Cell-Tracking Model Dashboard (Use Case 2)

## Files
| File | What it is |
|---|---|
| `index.html` | Page layout: matrix panel (controls, gray-cell note, `<svg id="matrix">`, example list), then a row with `<svg id="bar_chart">` and the error scatter (`<svg id="error_scatter">`, outlier checkbox, count line). |
| `script.js` | Loads the CSVs with `d3.csv`, then one section per view: matrix, bar chart, error scatter. |
| `style.css` | Styling for the page and the matrix. |
| `data/outcome_counts.csv` | One row per model / cell_line / sequence / category / outcome with its `count`. Same numbers as Milestone 2. |
| `data/outcome_examples.csv` | Up to 25 example cases per group (frame, cell, expected, predicted) for the click-a-cell list. |
| `data/error_points.csv` | One row per wrong link (Wrong cell / Wrongly joined) with `moved_px` and `how_wrong_px` for the error scatter. |
| `prep_data.py` | Regenerates all three CSVs from the course data. |

## Run it
`d3.csv` cannot read local files when `index.html` is double-clicked, so start a local server in this folder:
```
python -m http.server 8000
```
then open http://localhost:8000 in a browser. (On a Mac you may need `python3`.)

To regenerate the data (only if the classification rules change):
```
pip install pandas
python prep_data.py CPSC4030_6030_data/
```

## For the bar chart / error scatter
- `drawBarChart(counts)` receives the parsed `outcome_counts.csv` rows (numbers already converted), so the bar chart can use exactly the same categories and counts as the matrix.
- Shared constants at the top of `script.js`: `MODELS`, `ROWS` (situations), `ALL_COLS` (outcomes), `POSSIBLE`, `MODEL_COLORS` (one color per model, used by the bar chart and the scatter).
- The matrix's controls use the ids `model-select`, `line-buttons`, `seq-select`, `errors-only`, `reset`, plus a shared `#tooltip` div.
- `drawErrorScatter(points)` returns `update({ model, line, seq })`; `drawMatrix` calls it after every render, so the scatter follows the filter bar.

## Matrix interactions
- Model dropdown (All / LAP / Trackastra / LineageMapper); click a model's name to focus it, click again to go back to all.
- Cell-line buttons and sequence dropdown recompute the matrices; "Errors only" hides the Correct column.
- Hover a cell for a tooltip; hover a row label to highlight that row in every matrix.
- Click a cell to list example cases (a sample: earliest 25 per sequence; the panel shows the full count).
- Animated transitions on every change; Reset clears everything.

## Data notes
Excluded: cells about to divide (565), cells leaving the field of view (2,204) and stationary cells (696),
because none of them appear as link sources in the model files; and the 13 GT-only sequences.
